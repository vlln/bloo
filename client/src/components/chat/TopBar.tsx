import { Bell, BellOff, Moon, PanelRight, Sparkles, Sun } from 'lucide-react'
import { togglePetWindow, type CoreAgentState } from '@/lib/gateway'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface TopBarProps {
  personaName: string
  connected: boolean
  coreState: CoreAgentState
  activity?: string
  pendingCount: number
  dnd: boolean
  workMode: boolean
  dark: boolean
  onJumpToPending: () => void
  onToggleDnd: () => void
  onToggleWorkMode: () => void
  onToggleTheme: () => void
}

export function TopBar({
  personaName,
  connected,
  coreState,
  activity,
  pendingCount,
  dnd,
  workMode,
  dark,
  onJumpToPending,
  onToggleDnd,
  onToggleWorkMode,
  onToggleTheme,
}: TopBarProps) {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

  return (
    <header
      data-tauri-drag-region
      className={cn(
        'h-12 shrink-0 pr-4 flex items-center justify-between select-none',
        isTauri ? 'pl-20' : 'pl-4',
      )}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          title={activity ? `${coreState} · ${activity}` : coreState}
          className={cn(
            'h-2 w-2 rounded-full transition-colors duration-200',
            !connected && 'bg-[var(--status-danger)]',
            connected && coreState === 'dnd' && 'bg-[var(--text-muted)]',
            connected &&
              coreState === 'waiting_user' &&
              'bg-[var(--status-warning)] animate-breathe shadow-[0_0_8px_var(--status-warning)]',
            connected &&
              coreState === 'working' &&
              'bg-[var(--accent-primary)] animate-breathe shadow-[0_0_8px_var(--accent-primary)]',
            connected && coreState === 'idle' && 'bg-[var(--accent-primary)] opacity-85',
          )}
        />
        <span className="text-[14px] font-medium tracking-tight text-[var(--text-primary)]">
          {personaName}
        </span>
      </div>

      <div className="flex items-center gap-1.5">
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
      </div>
    </header>
  )
}
