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

// On a phone the buttons leave her name about 100px, too little to say what she is doing, so there the
// line takes the whole width of a second row; from `sm` up it sits in her name's column.
const doingClass = 'col-start-2 col-end-4 row-start-2 min-w-0 justify-self-start max-w-full truncate pb-1.5 text-[11.5px] leading-[1.3] text-[var(--text-muted)] transition-colors duration-200 sm:col-end-3 sm:self-start sm:pb-0'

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

  return (
    <header
      data-tauri-drag-region="deep"
      className={cn(
        'min-h-12 shrink-0 pr-4 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 select-none',
        doing && 'content-center',
        isTauri ? 'pl-20' : 'pl-4',
      )}
    >
      <span
        aria-hidden="true"
        title={activity ? `${coreState} · ${activity}` : coreState}
        className={cn(
          'col-start-1 row-start-1 h-2 w-2 shrink-0 rounded-full transition-colors duration-200',
          doing && 'sm:row-end-3',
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
      <span
        className={cn(
          'col-start-2 row-start-1 min-w-0 truncate text-[14px] font-medium leading-tight tracking-tight text-[var(--text-primary)]',
          doing && 'sm:self-end',
        )}
      >
        {personaName}
      </span>
      {doing && (doing.opensTasks && !workMode ? (
        <button
          type="button"
          data-doing={doing.tone}
          role="status"
          title={doing.text}
          onClick={onToggleWorkMode}
          className={cn(doingClass, 'cursor-pointer text-left hover:text-[var(--text-primary)]')}
        >
          {doing.text}
        </button>
      ) : (
        <span data-doing={doing.tone} role="status" title={doing.text} className={doingClass}>
          {doing.text}
        </span>
      ))}

      <div className={cn('col-start-3 row-start-1 flex shrink-0 items-center gap-1.5', doing && 'sm:row-end-3')}>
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
