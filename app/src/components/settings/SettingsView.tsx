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

const CATEGORIES: Array<{ id: SettingsCategory; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'appearance', label: '通用与外观', icon: Palette },
  { id: 'channels', label: '通道', icon: Globe },
  { id: 'capabilities', label: '能力与安全', icon: Shield },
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
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const [gazeEnabled, setGazeEnabled] = React.useState(() => {
    try { return typeof window !== 'undefined' ? window.localStorage.getItem('whale.pet.gaze') !== 'off' : true } catch { return true }
  })
  const [keyConfigured, setKeyConfigured] = React.useState(() => Boolean(workKey()))
  const [keyDraft, setKeyDraft] = React.useState('')

  const petChannel = (gatewayStatus?.channels ?? []).find((c) => c.id === 'pet' || c.rawId === 'desktop:pet')
  const petOnline = petChannel?.status === 'online'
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
    const owner = act.owner.kind === 'goal' ? `目标：${act.owner.title || act.owner.id}` : act.kind === 'worker' ? '她派出的执行器' : ''
    const when = act.nextRunAt
      ? `下次 ${new Date(act.nextRunAt).toLocaleString()}`
      : act.lastRunAt ? `上次 ${new Date(act.lastRunAt).toLocaleString()}` : '待触发'
    const Icon = act.kind === 'schedule' ? CalendarClock : act.kind === 'worker' ? Cpu : Activity
    return (
      <SettingsRow
        key={act.id}
        icon={<span className={tile}><Icon aria-hidden="true" className="h-3.5 w-3.5" /></span>}
        title={act.title}
        subtitle={[act.description, owner, when].filter(Boolean).join(' · ')}
        control={
          <span className="inline-flex items-center gap-2">
            {act.status === 'running' ? (
              <Badge tone="accent">运行中</Badge>
            ) : act.status === 'failed' ? (
              <Badge tone="danger">异常</Badge>
            ) : null}
            {(act.toggle === 'routine' || act.toggle === 'schedule') && (
              <Switch
                checked={enabled}
                aria-label={`${act.title}开关`}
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
          <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">设置</h1>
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
                <span>{label}</span>
              </button>
            )
          })}
        </div>
      </aside>

      {/* 右 Z1 抬升面板：macOS Grouped Inset List */}
      <div className="elevated-panel flex-1 min-w-0 h-full overflow-y-auto scroll-none px-6 py-6">
        <div className="mx-auto max-w-[620px] space-y-5">
            {!connected && category !== 'appearance' && (
              <StatusBanner message="本地服务暂未连接，连接恢复后将自动同步状态" />
            )}

            {category === 'appearance' && (
              <>
                <SettingsGroup title="外观">
                  <SettingsRow
                    title="颜色模式"
                    control={
                      <SegmentedControl
                        aria-label="颜色模式"
                        value={colorMode}
                        options={[
                          { value: 'light', label: '浅色' },
                          { value: 'dark', label: '深色' },
                          { value: 'system', label: '跟随系统' },
                        ]}
                        onValueChange={(next) => onChangeColorMode(next as ColorMode)}
                      />
                    }
                  />
                  <SettingsRow
                    title="主题配色"
                    control={
                      <div className="flex items-center gap-2" role="radiogroup" aria-label="主题配色">
                        {THEME_PALETTES.map((item) => {
                          const selected = palette === item.id
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              aria-label={item.label.zh}
                              title={item.label.zh}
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
                  <SettingsGroup title="访问密钥">
                    <SettingsRow
                      title="Gateway 密钥"
                      subtitle={keyConfigured ? '已保存于当前浏览器标签页' : '未配置'}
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
                          移除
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
                        aria-label="Gateway 密钥"
                        placeholder="输入本地 Gateway 密钥"
                        value={keyDraft}
                        onChange={(e) => setKeyDraft(e.target.value)}
                        className="min-w-0 flex-1 h-8 rounded-[9px] border border-[var(--border-hairline)] bg-[var(--bg-pill)] px-3 text-[12px] outline-none focus:border-[var(--accent-primary)]"
                      />
                      <Button type="submit" size="sm" variant="primary">
                        {keyConfigured ? '更换' : '保存'}
                      </Button>
                    </form>
                  </SettingsGroup>
                )}
              </>
            )}

            {category === 'channels' && (
              <>
                <SettingsGroup title="桌面通道">
                  <SettingsDisclosureRow
                    icon={<span className={tile}><Monitor aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title="桌宠"
                    subtitle="常驻桌面轻陪伴前台"
                    trailing={<Badge tone={petOnline ? 'success' : 'neutral'}>{petOnline ? '在线' : '离线'}</Badge>}
                    defaultOpen
                  >
                    <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                      {isTauri && (
                        <SettingsRow
                          title="桌宠窗口"
                          subtitle="切换桌面形象显示或隐藏"
                          control={
                            <Button size="sm" variant="secondary" onClick={() => void togglePetWindow()}>
                              切换显示
                            </Button>
                          }
                        />
                      )}
                      {onToggleDnd && (
                        <SettingsRow
                          title="勿扰模式"
                          subtitle="暂停主动提醒与桌宠气泡"
                          control={
                            <Switch checked={dnd} aria-label="勿扰模式" onCheckedChange={onToggleDnd} />
                          }
                        />
                      )}
                      <SettingsRow
                        title="眼神跟随"
                        subtitle="桌宠注视并轻柔跟随光标方向"
                        control={
                          <Switch
                            checked={gazeEnabled}
                            aria-label="眼神跟随"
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

                <SettingsGroup title="外部消息渠道">
                  <SettingsDisclosureRow
                    icon={<span className={tile}><Globe aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title="飞书"
                    subtitle="收发消息、确认卡片与长连接"
                    defaultOpen={false}
                  >
                    <FeishuSetupPanel onSetWorkKey={onSetWorkKey} />
                  </SettingsDisclosureRow>
                </SettingsGroup>
              </>
            )}

            {category === 'capabilities' && (
              <>
                <SettingsGroup title="本地执行器">
                  {workers.length > 0 ? (
                    workers.map((worker) => (
                      <SettingsRow
                        key={worker.id}
                        icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                        title={worker.name || worker.id}
                        subtitle={worker.currentTask || worker.driver || worker.kind || 'local'}
                        control={
                          (worker.status === 'busy' || worker.status === 'running') ? (
                            <Badge tone="accent">运行中</Badge>
                          ) : undefined
                        }
                      />
                    ))
                  ) : (
                    <SettingsRow
                      icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title="本地执行器"
                      subtitle="主助手按需自动调度本地执行器"
                      control={!connected ? <Badge tone="warning">离线</Badge> : undefined}
                    />
                  )}
                </SettingsGroup>

                {(systemActivities.length > 0 || scheduleActivities.length > 0) && (
                  <SettingsGroup title="后台活动">
                    {activityToggles.error && <p role="alert" className="px-4 py-2 text-[12px] text-[var(--status-danger)]">{activityToggles.error}</p>}
                    {systemActivities.map(renderActivity)}
                    {scheduleActivities.length > 0 && (
                      <SettingsDisclosureRow
                        icon={<span className={tile}><CalendarClock aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                        title={`定时任务 ${scheduleActivities.length} 项`}
                        subtitle="归属各目标，可在这里开关"
                      >
                        {scheduleActivities.map(renderActivity)}
                      </SettingsDisclosureRow>
                    )}
                  </SettingsGroup>
                )}

                {skills.length > 0 && (
                  <SettingsGroup title="技能库">
                    <SettingsDisclosureRow
                      icon={<span className={tile}><Sparkles aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title={`已装配 ${skills.length} 项技能`}
                      subtitle="跨助手可复用的标准办事流程"
                      defaultOpen={false}
                    >
                      <div className="-mx-4 -my-3 divide-y divide-[var(--border-hairline)]">
                        {skills.map((sk) => (
                          <SettingsRow
                            key={sk.id}
                            title={sk.name}
                            subtitle={sk.description || undefined}
                            control={sk.path && onOpenSkill ? (
                              <Button size="sm" variant="ghost" aria-label={`查看技能 ${sk.name}`} onClick={() => onOpenSkill(sk.name)}>
                                查看
                              </Button>
                            ) : undefined}
                          />
                        ))}
                      </div>
                    </SettingsDisclosureRow>
                  </SettingsGroup>
                )}

                <SettingsGroup title="模型接入">
                  <SettingsRow
                    icon={<span className={tile}><KeyRound aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                    title="DeepSeek 模型"
                    subtitle={
                      modelAuth?.ready
                        ? `${modelAuth.account.status === 'credential-stored' ? 'DeepSeek 账号' : 'API Key'} · ${modelAuth.selection.model}`
                        : '尚未登录或配置 API Key'
                    }
                    control={
                      <Button size="sm" variant={modelAuth?.ready ? 'secondary' : 'primary'} onClick={() => onOpenModelAuth?.()}>
                        {modelAuth?.ready ? '更换' : '登录 / 配置'}
                      </Button>
                    }
                  />
                  {hostUrl && (
                    <SettingsRow
                      icon={<span className={tile}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title="DSH 后台控制台"
                      subtitle="高级排障与更多底层配置"
                      control={
                        <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(hostUrl)}>
                          打开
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
