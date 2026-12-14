import * as React from 'react'
import { Bell, Cpu, FileText, Globe, Package as PackageCheck, Sparkle as Sparkles } from '@phosphor-icons/react'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Select } from '@/components/ui/select'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { CollapsibleSectionRow, PanelRow, SectionPanel } from '@/components/ui/section-panel'
import { StatusDot } from '@/components/ui/status-dot'
import { ContentUnavailable } from '@/components/ui/content-unavailable'
import { HostConfirmationCard } from '@/components/work/HostConfirmationCard'
import { RichCard } from '@/components/chat/RichCard'
import { chatLocale, chatMessages } from '@/components/chat/chat-text'
import { applyThemeSelection, DARK_THEMES, LIGHT_THEMES, type DarkTheme, type LightTheme } from '@/lib/theme'

/**
 * 仅开发态可见的内置 UI Showcase（访问 ?surface=showcase）。
 * 用于在常规宽度与窄宽度、4 套主题 × 浅/深色下肉眼核对 6 类基础原语，防止遮挡与视觉漂移。
 */
export function UiShowcase() {
  const [dark, setDark] = React.useState(false)
  const [lightTheme, setLightTheme] = React.useState<LightTheme>('paper')
  const [darkTheme, setDarkTheme] = React.useState<DarkTheme>('midnight')
  const [narrow, setNarrow] = React.useState(false)
  const [toggleA, setToggleA] = React.useState(true)
  const [toggleB, setToggleB] = React.useState(false)
  const [mode, setMode] = React.useState<'light' | 'dark' | 'system'>('light')
  const [model, setModel] = React.useState('balanced')
  const [text, setText] = React.useState('')

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
    applyThemeSelection(dark, lightTheme, darkTheme)
  }, [dark, lightTheme, darkTheme])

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
              {(dark ? DARK_THEMES : LIGHT_THEMES).map((item) => {
                const selected = dark ? darkTheme === item.id : lightTheme === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={item.label.zh}
                    onClick={() => (dark ? setDarkTheme(item.id as DarkTheme) : setLightTheme(item.id as LightTheme))}
                    className={
                      selected
                        ? 'h-6 w-6 rounded-full p-0.5 ring-2 ring-[var(--accent-primary)] cursor-pointer'
                        : 'h-6 w-6 rounded-full p-0.5 opacity-80 hover:opacity-100 cursor-pointer'
                    }
                  >
                    <span
                      aria-hidden="true"
                      className="block h-full w-full rounded-full border border-black/15"
                      style={{ background: `linear-gradient(135deg, ${item.bg} 50%, ${item.accent} 50%)` }}
                    />
                  </button>
                )
              })}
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
              trailing={<StatusDot tone="success">已连接</StatusDot>}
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

          <SectionPanel title="4. Ticket vs Bubble（票据 vs 气泡分层对照）">
            <TicketLayerDemo narrow={narrow} />
          </SectionPanel>

          <ContentUnavailable title="后台正在准备" />
        </div>
      </div>
    </div>
  )
}

/** Ticket-vs-bubble layering demo (dev only): speech bubbles sit next to mechanism tickets
 *  (confirmation card, work/delivery card, file delivery chip, routine progress card),
 *  reproducing the exact containers MessageStream renders. */
function TicketLayerDemo({ narrow }: { narrow?: boolean }) {
  const words = chatMessages[chatLocale()]
  const demoConfirmation = {
    card: {
      cardId: 'demo-grant',
      tool: 'capability_register',
      summary: { key: 'confirmation.capability.grant', text: 'Docs MCP' },
      detail: JSON.stringify({ id: 'docs', kind: 'connector', name: 'Docs MCP', description: 'Search team docs', transport: 'mcp',
        entrypoint: 'npx docs-mcp', permissions: ['docs:read'], riskLevel: 'grants-capability',
        scope: { type: 'task', taskId: 'demo-task' }, expiresAt: '2026-12-01T02:00:00.000Z' }),
    },
    status: 'pending' as const,
  }
  const demoRichCard = {
    card_id: 'demo-routine',
    mode: 'structured' as const,
    title: words.showcaseRoutine,
    summary: '',
    status: 'active' as const,
    steps: [
      { label: 'Collect notes', state: 'done' as const },
      { label: 'Consolidate into memory', state: 'running' as const },
      { label: 'Archive', state: 'pending' as const },
    ],
    created_at: '2026-12-01T02:00:00.000Z',
    updated_at: '2026-12-01T02:00:00.000Z',
  }
  return (
    <div className="flex flex-col gap-4 px-4 py-4">
      {/* 对照：她说的话 —— 圆角气泡 */}
      <div className="flex flex-col items-start">
        <div className="glass-surface w-fit max-w-[86%] rounded-[16px] px-3.5 py-2 text-[14px] leading-[1.6] text-[var(--text-primary)]">
          {words.showcaseBubbleDemo}
        </div>
      </div>
      {/* 票据：机制状态 —— 直角、强描边、独立面板、无气泡尾部 */}
      <div className="w-full max-w-[560px]">
        <HostConfirmationCard state={demoConfirmation} at="09:41" onDecide={() => {}} />
      </div>
      <div className={narrow ? 'w-full' : 'w-full max-w-[560px]'}>
        <div className="ticket-surface w-full px-4 py-3">
          <header className="flex items-center gap-2.5">
            <span className="h-7 w-7 shrink-0 rounded-[8px] flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--bg-pill)] text-[var(--text-secondary)]">
              <PackageCheck className="h-3.5 w-3.5" />
            </span>
            <h3 className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--text-primary)]">{words.cardDelivery}</h3>
            <StatusDot tone="warning">{words.cardAwaitReview}</StatusDot>
          </header>
          <p className="mt-2.5 text-[13px] leading-[1.6] text-[var(--text-body)]">{words.showcaseTicketDemo}</p>
          <button
            type="button"
            className="mt-2.5 w-full px-3 py-2 rounded-[8px] bg-[var(--bg-pill)] border border-dashed border-[var(--border-ticket)] hover:bg-[var(--bg-surface-hover)] flex items-center justify-between gap-2 text-[13px] cursor-default transition-colors"
          >
            <span className="flex items-center gap-2 min-w-0">
              <FileText className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
              <span className="block font-medium text-[var(--text-primary)] truncate">{words.showcaseReport}</span>
            </span>
            <span className="text-[11px] text-[var(--text-secondary)] shrink-0">{words.showcaseFileDelivery}</span>
          </button>
        </div>
      </div>
      <div className="w-full max-w-[560px]">
        <RichCard card={demoRichCard} />
      </div>
    </div>
  )
}
