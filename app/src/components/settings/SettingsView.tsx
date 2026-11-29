import * as React from 'react'
import { Activity, Cpu, ExternalLink, Globe, Monitor, Palette, Shield, Sparkles } from 'lucide-react'
import {
  openExternalTarget,
  togglePetWindow,
  workKey,
  type GatewayStatusSnapshot,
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

export type SettingsCategory = 'appearance' | 'channels' | 'capabilities'
export type ColorMode = 'light' | 'dark' | 'system'

interface SettingsViewProps {
  category: SettingsCategory
  onSelectCategory: (cat: SettingsCategory) => void
  connected: boolean
  gatewayStatus: GatewayStatusSnapshot | null
  colorMode: ColorMode
  onChangeColorMode: (mode: ColorMode) => void
  palette: ThemePalette
  onSelectPalette: (palette: ThemePalette) => void
  onSetWorkKey: (key: string) => void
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
  colorMode,
  onChangeColorMode,
  palette,
  onSelectPalette,
  onSetWorkKey,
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
  const routines = gatewayStatus?.routines ?? []
  const skills = gatewayStatus?.skills ?? []
  const hostUrl = gatewayStatus?.hostUrl

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col">
      <header
        data-tauri-drag-region="deep"
        className="h-12 shrink-0 px-5 flex items-center justify-between border-b border-[var(--border-hairline)]/60 bg-[var(--bg-canvas)]/70 backdrop-blur-md select-none"
      >
        <h1 className="text-[15px] font-semibold text-[var(--text-primary)]">设置</h1>
      </header>

      <div className="flex-1 min-h-0 flex">
        {/* 左栏 200px：三大系统设置分类 */}
        <div className="w-[200px] shrink-0 border-r border-[var(--border-hairline)] p-3 space-y-1">
          {CATEGORIES.map(({ id, label, icon: Icon }) => {
            const selected = category === id
            return (
              <button
                key={id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => onSelectCategory(id)}
                className={cn(
                  'w-full flex items-center gap-2.5 rounded-[10px] px-3 py-2 text-[13px] transition-colors cursor-pointer',
                  selected
                    ? 'glass-surface text-[var(--text-primary)] font-medium shadow-[var(--shadow-control)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]',
                )}
              >
                <Icon className={cn('h-4 w-4 shrink-0', selected && 'text-[var(--accent-primary)]')} />
                <span>{label}</span>
              </button>
            )
          })}
        </div>

        {/* 右栏：macOS Grouped Inset List */}
        <div className="flex-1 min-w-0 overflow-y-auto scroll-hover p-5">
          <div className="max-w-[600px] space-y-4">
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
                          <Badge tone={worker.status === 'busy' || worker.status === 'running' ? 'accent' : 'success'}>
                            {worker.status === 'busy' || worker.status === 'running' ? '运行中' : '就绪'}
                          </Badge>
                        }
                      />
                    ))
                  ) : (
                    <SettingsRow
                      icon={<span className={tile}><Cpu aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title="本地执行器"
                      subtitle="主助手按需自动调度本地执行器"
                      control={<Badge tone={connected ? 'success' : 'neutral'}>{connected ? '就绪' : '离线'}</Badge>}
                    />
                  )}
                </SettingsGroup>

                {routines.length > 0 && (
                  <SettingsGroup title="后台作业">
                    {routines.map((rt) => (
                      <SettingsRow
                        key={rt.name}
                        icon={<span className={tile}><Activity aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                        title={rt.name}
                        subtitle={rt.lastRunAt ? `上次运行 · ${new Date(rt.lastRunAt).toLocaleString()}` : '待触发'}
                        control={
                          <Badge tone={rt.running ? 'accent' : rt.lastStatus === 'error' ? 'danger' : 'neutral'}>
                            {rt.running ? '运行中' : rt.lastStatus === 'error' ? '异常' : '空闲'}
                          </Badge>
                        }
                      />
                    ))}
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
                          />
                        ))}
                      </div>
                    </SettingsDisclosureRow>
                  </SettingsGroup>
                )}

                {hostUrl && (
                  <SettingsGroup title="模型与高级配置">
                    <SettingsRow
                      icon={<span className={tile}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" /></span>}
                      title="DSH 后台控制台"
                      subtitle="配置大模型 API Key、模型切换与底层调试"
                      control={
                        <Button size="sm" variant="secondary" onClick={() => void openExternalTarget(hostUrl)}>
                          打开
                        </Button>
                      }
                    />
                  </SettingsGroup>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
