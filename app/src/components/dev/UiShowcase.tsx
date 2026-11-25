import * as React from 'react'
import { Bell, Cpu, Globe, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Select } from '@/components/ui/select'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { CollapsibleSectionRow, PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { Badge } from '@/components/ui/badge'
import { StatusBanner } from '@/components/ui/status-banner'
import { applyThemePalette, THEME_PALETTES, type ThemePalette } from '@/lib/theme'

/**
 * 仅开发态可见的内置 UI Showcase（访问 ?surface=showcase）。
 * 用于在常规宽度与窄宽度、4 套主题 × 浅/深色下肉眼核对 6 类基础原语，防止遮挡与视觉漂移。
 */
export function UiShowcase() {
  const [dark, setDark] = React.useState(false)
  const [palette, setPalette] = React.useState<ThemePalette>('arctic')
  const [narrow, setNarrow] = React.useState(false)
  const [toggleA, setToggleA] = React.useState(true)
  const [toggleB, setToggleB] = React.useState(false)
  const [mode, setMode] = React.useState<'light' | 'dark' | 'system'>('light')
  const [model, setModel] = React.useState('balanced')
  const [text, setText] = React.useState('')

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])

  React.useEffect(() => {
    applyThemePalette(palette)
  }, [palette])

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] p-5">
      <div className="mx-auto max-w-4xl space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
          <div>
            <h1 className="text-[16px] font-semibold">Whale UI Showcase (Dev)</h1>
            <p className="text-[12px] text-[var(--text-secondary)]">
              6 类标准原语 · 4px 网格 · 4 套主题 × 浅/深色 · 窄宽防遮挡自检
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              aria-label="容器宽度"
              value={narrow ? 'narrow' : 'normal'}
              options={[
                { value: 'normal', label: '常规宽度' },
                { value: 'narrow', label: '窄抽屉 (360px)' },
              ]}
              onValueChange={(v) => setNarrow(v === 'narrow')}
            />
            <SegmentedControl
              aria-label="明暗模式"
              value={dark ? 'dark' : 'light'}
              options={[
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
              ]}
              onValueChange={(v) => setDark(v === 'dark')}
            />
            <div className="flex items-center gap-1.5 pl-1" role="radiogroup" aria-label="主题色板">
              {THEME_PALETTES.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={palette === item.id}
                  title={item.label.zh}
                  onClick={() => setPalette(item.id)}
                  className={
                    palette === item.id
                      ? 'h-6 w-6 rounded-full p-0.5 ring-2 ring-[var(--accent-primary)] cursor-pointer'
                      : 'h-6 w-6 rounded-full p-0.5 opacity-80 hover:opacity-100 cursor-pointer'
                  }
                >
                  <span
                    aria-hidden="true"
                    className="block h-full w-full rounded-full border border-black/15"
                    style={{ backgroundColor: item.swatch }}
                  />
                </button>
              ))}
            </div>
          </div>
        </header>

        <div className={narrow ? 'mx-auto w-[360px] space-y-4' : 'space-y-4'}>
          <SectionPanel title="1. Button（严格 1~2 词 + Tooltip）">
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <Button variant="primary" tooltip="保存当前更改">保存</Button>
              <Button variant="secondary" tooltip="发送测试请求">测试</Button>
              <Button variant="ghost" tooltip="重置为默认">重置</Button>
              <Button variant="destructive" tooltip="断开当前连接">断开</Button>
              <Button size="sm" variant="secondary" tooltip="刷新列表">刷新</Button>
              <Button size="icon" variant="ghost" tooltip="提醒开关" aria-label="提醒开关">
                <Bell className="h-4 w-4" />
              </Button>
            </div>
          </SectionPanel>

          <SectionPanel title="2. Switch & SegmentedControl & Select">
            <PanelRow
              icon={<Sparkles className="h-4 w-4 text-[var(--text-muted)]" />}
              title="乐观开关（零抖动）"
              subtitle="点击瞬间切换，无全组灰化闪烁"
              control={<Switch checked={toggleA} onCheckedChange={setToggleA} aria-label="乐观开关" />}
            />
            <PanelRow
              title="颜色模式"
              control={
                <SegmentedControl
                  aria-label="颜色模式"
                  value={mode}
                  options={[
                    { value: 'light', label: '浅色' },
                    { value: 'dark', label: '深色' },
                    { value: 'system', label: '自动' },
                  ]}
                  onValueChange={setMode}
                />
              }
            />
            <PanelRow
              icon={<Cpu className="h-4 w-4 text-[var(--text-muted)]" />}
              title="弹出选择菜单"
              control={
                <Select
                  aria-label="响应模式"
                  value={model}
                  options={[
                    { value: 'fast', label: '轻量快速', description: '适合日常闲聊' },
                    { value: 'balanced', label: '均衡模式', description: '默认推荐' },
                    { value: 'deep', label: '深度推理', description: '适合复杂分析' },
                  ]}
                  onValueChange={setModel}
                />
              }
            />
          </SectionPanel>

          <SectionPanel title="3. CollapsibleSectionRow（统一可折叠面板）">
            <CollapsibleSectionRow
              icon={<Globe className="h-4 w-4 text-[var(--text-muted)]" />}
              title="飞书通道"
              subtitle="长连接收发消息与互动卡片"
              trailing={<Badge tone="success">已连接</Badge>}
            >
              <div className="space-y-2.5">
                <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="App ID / 密钥" />
                <Textarea rows={2} placeholder="备注或自定义配置..." />
                <div className="flex items-center justify-between gap-2">
                  <Switch checked={toggleB} onCheckedChange={setToggleB} aria-label="自动重连" />
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="secondary" tooltip="校验连通性">测试</Button>
                    <Button size="sm" variant="primary" tooltip="保存并应用">保存</Button>
                  </div>
                </div>
              </div>
            </CollapsibleSectionRow>
          </SectionPanel>

          <StatusBanner message="服务暂不可用：本地宿主尚未启动，恢复后会自动重连。" />
        </div>
      </div>
    </div>
  )
}
