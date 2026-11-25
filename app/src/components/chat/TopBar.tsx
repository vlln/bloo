import { Bell, BellOff, Moon, PanelRight, Settings, Sparkles, Sun } from 'lucide-react'
import { togglePetWindow, type CoreAgentState } from '@/lib/gateway'
import type { DoingLine } from './doing-text'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface TopBarProps {
  personaName: string
  connected: boolean
  coreState: CoreAgentState
  activity?: string
  /** What she is doing right now, shown under her name. */
  doing?: DoingLine
  pendingCount: number
  dnd: boolean
  workMode: boolean
  settingsOpen: boolean
  dark: boolean
  onJumpToPending: () => void
  onToggleDnd: () => void
  onToggleWorkMode: () => void
  onToggleSettings: () => void
  onToggleTheme: () => void
}

// 两级状态：将后端活动/核心态提炼为 2~4 字简短动作短语，不暴露底层工具名或原始日志。
function formatActivityPhrase(
  connected: boolean,
  coreState: CoreAgentState,
  activity?: string,
  doingText?: string,
): { label: string; dotClass: string; active: boolean } {
  if (!connected) return { label: '已离线', dotClass: 'bg-[var(--status-danger)]', active: true }
  if (coreState === 'dnd') return { label: '勿扰中', dotClass: 'bg-[var(--text-muted)]', active: true }
  if (coreState === 'waiting_user') {
    return { label: '等你确认', dotClass: 'bg-[var(--status-warning)] animate-breathe', active: true }
  }
  if (coreState === 'working' || (activity && activity !== 'idle')) {
    const act = (activity || '').toLowerCase()
    const phrase = act.includes('search') || act.includes('brows')
      ? '搜索中'
      : act.includes('memory') || act.includes('note')
        ? '查记忆'
        : act.includes('tool') || act.includes('cod') || act.includes('exec')
          ? '调用工具'
          : act.includes('think') || act.includes('reason')
            ? '思考中'
            : doingText
              ? '处理中'
              : '思考中'
    return { label: phrase, dotClass: 'bg-[var(--accent-primary)] animate-breathe', active: true }
  }
  return { label: '', dotClass: 'bg-[var(--accent-primary)] opacity-60', active: false }
}

export function TopBar({
  personaName,
  connected,
  coreState,
  activity,
  doing,
  pendingCount,
  dnd,
  workMode,
  settingsOpen,
  dark,
  onJumpToPending,
  onToggleDnd,
  onToggleWorkMode,
  onToggleSettings,
  onToggleTheme,
}: TopBarProps) {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  const status = formatActivityPhrase(connected, coreState, activity, doing?.text)
  const statusTooltip = doing?.text || (activity ? `${coreState} · ${activity}` : coreState)

  return (
    <header
      data-tauri-drag-region="deep"
      className={cn(
        'h-12 shrink-0 pr-4 flex items-center justify-between gap-3 select-none border-b border-[var(--border-hairline)]/60 bg-[var(--bg-canvas)]/75 backdrop-blur-md z-10',
        isTauri ? 'pl-20' : 'pl-4',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
          {personaName}
        </span>

        {status.active && (
          doing?.opensTasks && !workMode ? (
            <button
              type="button"
              data-doing={doing.tone}
              role="status"
              title={statusTooltip}
              onClick={onToggleWorkMode}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--bg-pill)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', status.dotClass)} />
              <span>{status.label}</span>
            </button>
          ) : (
            <span
              data-doing={doing?.tone}
              role="status"
              title={statusTooltip}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--bg-pill)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
            >
              <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', status.dotClass)} />
              <span>{status.label}</span>
            </span>
          )
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {pendingCount > 0 && (
          <button
            type="button"
            onClick={onJumpToPending}
            className="btn-glass-surface h-7 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] font-medium cursor-pointer transition-transform duration-[var(--duration-press)] active:scale-[0.985]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-warning)]" />
            <span>{pendingCount} 待确认</span>
          </button>
        )}

        {isTauri && (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => void togglePetWindow()}
            aria-label="显示或隐藏桌宠"
            title="桌宠窗口"
          >
            <Sparkles className="h-4 w-4" />
          </Button>
        )}

        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleDnd}
          aria-label={dnd ? '关闭勿扰' : '开启勿扰'}
          title={dnd ? '勿扰中' : '勿扰'}
          className={cn(dnd && 'text-[var(--accent-primary)] bg-[var(--accent-soft)]')}
        >
          {dnd ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
        </Button>

        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleTheme}
          aria-label="切换主题"
          title={dark ? '浅色' : '深色'}
        >
          {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>

        <Button
          variant="ghost"
          size="sm"
          onClick={onToggleWorkMode}
          aria-pressed={workMode}
          title="工作模式 (⌘.)"
          className={cn(
            'gap-1.5 rounded-full px-3',
            workMode &&
              'glass-surface text-[var(--text-primary)] font-medium',
          )}
        >
          <PanelRight className="h-3.5 w-3.5" />
          <span>工作</span>
        </Button>
        <Button variant="ghost" size="icon" onClick={onToggleSettings} aria-label="设置" aria-pressed={settingsOpen}
          title="设置" className={cn(settingsOpen && 'glass-surface text-[var(--text-primary)]')}>
          <Settings className="h-4 w-4" />
        </Button>
      </div>
    </header>
  )
}
