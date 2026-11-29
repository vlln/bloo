import { MessageCircle, Settings, Target } from 'lucide-react'
import { cn } from '@/lib/utils'

export type PrimaryView = 'chat' | 'goals' | 'settings'

interface PrimaryNavProps {
  active: PrimaryView
  onSelect: (view: PrimaryView) => void
  hasUnreadChat?: boolean
  hasPendingApproval?: boolean
  isTauri?: boolean
}

export function PrimaryNav({
  active,
  onSelect,
  hasUnreadChat = false,
  hasPendingApproval = false,
  isTauri = false,
}: PrimaryNavProps) {
  const navBtn = (view: PrimaryView, label: string, shortcut: string, icon: React.ReactNode, badgeTone?: 'accent' | 'warning') => {
    const selected = active === view
    return (
      <button
        type="button"
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        title={`${label} (${shortcut})`}
        onClick={() => onSelect(view)}
        className={cn(
          'relative flex h-10 w-10 items-center justify-center rounded-[12px] transition-all duration-[var(--duration-press)] cursor-pointer',
          selected
            ? 'glass-surface text-[var(--accent-primary)] shadow-[var(--shadow-control)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-pill)] hover:text-[var(--text-primary)]',
        )}
      >
        {icon}
        {!selected && badgeTone && (
          <span
            aria-hidden="true"
            className={cn(
              'absolute top-1.5 right-1.5 h-2 w-2 rounded-full ring-2 ring-[var(--bg-canvas)]',
              badgeTone === 'warning' ? 'bg-[var(--status-warning)]' : 'bg-[var(--accent-primary)]',
            )}
          />
        )}
      </button>
    )
  }

  return (
    <nav
      aria-label="主导航"
      data-tauri-drag-region="deep"
      className={cn(
        'w-[76px] shrink-0 h-full flex flex-col items-center justify-between pb-4 border-r border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 backdrop-blur-md select-none z-20',
        isTauri ? 'pt-11' : 'pt-4',
      )}
    >
      <div className="flex flex-col items-center gap-2">
        {navBtn(
          'chat',
          '对话',
          '⌘1',
          <MessageCircle className="h-[18px] w-[18px]" />,
          hasPendingApproval ? 'warning' : hasUnreadChat ? 'accent' : undefined,
        )}
        {navBtn('goals', '目标', '⌘2', <Target className="h-[18px] w-[18px]" />)}
      </div>

      <div className="flex flex-col items-center gap-2">
        {navBtn('settings', '设置', '⌘,', <Settings className="h-[18px] w-[18px]" />)}
      </div>
    </nav>
  )
}
